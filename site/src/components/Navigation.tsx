import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';

import type { GalleryMedia } from '../lib/gallery-media';
import { buildGalleryExampleHref } from '../lib/playground-gallery';
import { buildPlaygroundNavModel, isExampleRouteActive } from '../lib/playground-nav';
import { getExampleAvailability } from '../lib/runtime-support';
import type { Example, ExamplesMap } from '../lib/types';
import { CURRENT_VERSION_ID, type VersionInfo } from '../lib/versions';
import { CapturePreview } from './CapturePreview';
import styles from './Navigation.module.scss';
import { NavigationLink } from './NavigationLink';
import { NavigationSection } from './NavigationSection';
import { css } from './react-utils';
import { useCaptureIntent } from './useCaptureIntent';
import { useCaptureMedia } from './useCaptureMedia';

export interface NavigationProps {
  baseUrl?: string;
  focusSearchRequest?: number;
  headerAction?: ReactNode;
  galleryHref?: string;
  galleryActive?: boolean;
  onOpenGallery?: () => void;
  activeExample: Example | null;
  examples: ExamplesMap;
  loaded: boolean;
  loadError: string | null;
  selectedVersion: VersionInfo | null;
  onSelectExample(path: string): void;
}

const NavigationPreview = ({
  anchor,
  example,
  media,
  baseUrl,
}: {
  anchor: HTMLAnchorElement;
  example: Example;
  media: GalleryMedia;
  baseUrl: string;
}): JSX.Element => {
  const popupRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const position = (): void => {
      const popup = popupRef.current;

      if (!popup) {
        return;
      }

      const bounds = anchor.getBoundingClientRect();
      const width = popup.offsetWidth;
      const height = popup.offsetHeight;
      const right = bounds.right + 12;
      const left = right + width <= window.innerWidth - 12 ? right : Math.max(12, bounds.left - width - 12);
      popup.style.left = `${left}px`;
      popup.style.top = `${Math.max(12, Math.min(bounds.top, window.innerHeight - height - 12))}px`;
    };

    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);

    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [anchor]);

  return createPortal(
    <div ref={popupRef} className={css(styles, 'preview')} aria-hidden="true" data-navigation-preview>
      <CapturePreview title={example.title} media={media} baseUrl={baseUrl} active />
      <div className={css(styles, 'preview-copy')}>
        <strong>{example.title}</strong>
        <p>{example.description}</p>
      </div>
    </div>,
    document.body,
  );
};

export const Navigation = ({
  baseUrl = import.meta.env.BASE_URL,
  focusSearchRequest = 0,
  headerAction,
  galleryHref,
  galleryActive = false,
  onOpenGallery,
  activeExample,
  examples,
  loaded,
  loadError,
  onSelectExample,
  selectedVersion,
}: NavigationProps): JSX.Element => {
  const listRef = useRef<HTMLElement | null>(null);
  const allExamples = useMemo(() => Array.from(examples.values()).flat(), [examples]);
  const categories = useMemo(() => buildPlaygroundNavModel(allExamples), [allExamples]);
  const { preview, bindPreview, dismissPreview } = useCaptureIntent(260);
  const getMedia = useCaptureMedia(baseUrl);
  const previewExample = preview ? allExamples.find(example => example.path === preview.path) : undefined;
  const previewMedia = previewExample ? getMedia(previewExample.path, selectedVersion?.id ?? CURRENT_VERSION_ID) : null;

  useEffect(() => {
    if (focusSearchRequest === 0) {
      return;
    }

    const deadline = performance.now() + 1000;
    let frame = 0;

    const focusVisibleEntry = (): void => {
      const selected = listRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
      const candidates = [selected, selected?.closest('details')?.querySelector('summary'), listRef.current?.querySelector('summary')];
      const entry = candidates.find(
        candidate =>
          candidate &&
          !candidate.closest('details:not([open]) > :not(summary)') &&
          getComputedStyle(candidate).visibility !== 'hidden' &&
          candidate.getClientRects().length > 0,
      );

      if (entry) {
        entry.focus();
      } else if (performance.now() < deadline) {
        frame = requestAnimationFrame(focusVisibleEntry);
      }
    };

    frame = requestAnimationFrame(focusVisibleEntry);

    return () => cancelAnimationFrame(frame);
  }, [focusSearchRequest]);

  useEffect(() => {
    const list = listRef.current;
    const selected = list?.querySelector('[aria-current="page"]');

    if (list && selected) {
      const listBounds = list.getBoundingClientRect();
      const bounds = selected.getBoundingClientRect();
      list.scrollTop += bounds.top - listBounds.top - (list.clientHeight - bounds.height) / 2;
    }
  }, [activeExample?.path, loaded]);

  return (
    <section className={css(styles, 'root')}>
      {(galleryHref !== undefined || headerAction != null) && (
        <div className={css(styles, 'catalog-summary')}>
          {galleryHref ? (
            <a
              href={galleryHref}
              className={css(styles, 'gallery-link')}
              aria-current={galleryActive ? 'page' : undefined}
              data-modal-initial-focus={galleryActive ? '' : undefined}
              onClick={event => {
                if (onOpenGallery && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                  event.preventDefault();
                  dismissPreview();
                  onOpenGallery();
                }
              }}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
                <path d="M2 2h4v4H2zM10 2h4v4h-4zM2 10h4v4H2zM10 10h4v4h-4z" stroke="currentColor" />
              </svg>
              Gallery
            </a>
          ) : (
            <span>Examples</span>
          )}
          {headerAction}
        </div>
      )}
      <nav ref={listRef} aria-label="Examples">
        {loadError && <p className={css(styles, 'error')}>{loadError}</p>}
        {loaded && !loadError && categories.length === 0 && (
          <p className={css(styles, 'empty')} role="status">
            No examples available.
          </p>
        )}
        {!loaded && !loadError && (
          <p className={css(styles, 'empty')} role="status">
            Loading examples…
          </p>
        )}
        {!loadError &&
          loaded &&
          categories.map((category, index) => {
            const unavailableCount = category.examples.filter(example => !getExampleAvailability(example).available).length;
            const selected = category.examples.find(example => isExampleRouteActive(example.path, activeExample?.path));

            return (
              <NavigationSection
                key={category.slug}
                headline={category.title}
                unavailableCount={unavailableCount}
                activePath={selected?.path}
                initiallyOpen={!activeExample && index === 0}
              >
                {category.examples.map(example => {
                  const availability = getExampleAvailability(example);
                  const standaloneTool = selectedVersion?.id === CURRENT_VERSION_ID && example.path === 'debug-layer/asset-browser.js';

                  return (
                    <NavigationLink
                      key={example.path}
                      href={buildGalleryExampleHref(example.path, selectedVersion?.id ?? CURRENT_VERSION_ID, baseUrl)}
                      path={standaloneTool ? '' : example.path}
                      title={example.title}
                      description={example.description}
                      active={isExampleRouteActive(example.path, activeExample?.path)}
                      unavailable={!availability.available}
                      unavailableReason={availability.reason ?? ''}
                      previewBindings={bindPreview(example.path)}
                      onSelectExample={path => {
                        dismissPreview();
                        onSelectExample(path);
                      }}
                    />
                  );
                })}
              </NavigationSection>
            );
          })}
      </nav>
      {preview && previewExample && previewMedia && (
        <NavigationPreview anchor={preview.element} example={previewExample} media={previewMedia} baseUrl={baseUrl} />
      )}
    </section>
  );
};
