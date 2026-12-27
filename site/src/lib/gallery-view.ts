import type { GalleryCollection } from './playground-gallery';

export interface GalleryAnchor {
  path: string;
  /** Distance of the card from the top of the window. */
  top: number;
  /** The visitor left through this card, so it takes the focus back. */
  opened: boolean;
}

/** What a visitor had chosen in the gallery, and where they were. */
export interface GalleryView {
  category: string;
  feature: string;
  collection: GalleryCollection | null;
  limit: number;
  anchor: GalleryAnchor | null;
}

export const GALLERY_PAGE_SIZE = 12;
export const FIRST_GALLERY_VIEW: GalleryView = { category: '', feature: '', collection: null, limit: GALLERY_PAGE_SIZE, anchor: null };

const COLLECTIONS: readonly unknown[] = [null, 'all', 'featured', 'recent'];

const isAnchor = (value: unknown): value is GalleryAnchor => {
  const anchor = value as Partial<GalleryAnchor> | null | undefined;

  return typeof anchor?.path === 'string' && Number.isFinite(anchor.top) && typeof anchor.opened === 'boolean';
};

/** History state outlives a deployment and can come from any script, so only a complete view is used. */
export const parseGalleryView = (state: unknown): GalleryView | null => {
  const view = (state as { gallery?: Partial<GalleryView> } | null | undefined)?.gallery;

  if (
    typeof view?.category !== 'string' ||
    typeof view.feature !== 'string' ||
    !COLLECTIONS.includes(view.collection) ||
    !Number.isSafeInteger(view.limit) ||
    view.limit! < GALLERY_PAGE_SIZE
  ) {
    return null;
  }

  return {
    category: view.category,
    feature: view.feature,
    collection: view.collection!,
    limit: view.limit!,
    anchor: isAnchor(view.anchor) ? view.anchor : null,
  };
};

let latest: GalleryView | null = null;

/** Each gallery entry of the session history keeps its own view, so Back, Forward and Reload return to it. */
export const readGalleryView = (): GalleryView | null => parseGalleryView(window.history.state);

export const writeGalleryView = (view: GalleryView): void => {
  latest = view;

  try {
    window.history.replaceState({ ...window.history.state, gallery: view }, '');
  } catch {
    /* Browsers limit how often the history may be written. The next change saves again. */
  }
};

/** State for a new gallery entry, so that the workspace's own way back returns to the same place. */
export const continueGalleryView = (): { gallery: GalleryView } | null => latest && { gallery: latest };
