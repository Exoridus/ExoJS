import { type MouseEvent, useId, useMemo, useRef, useState } from 'react';

import { getPlaygroundHighlights } from '../lib/curation-catalog';
import {
  buildGalleryExampleHref,
  filterGalleryExamples,
  type GalleryCollection,
  type GalleryRecentExample,
  getGalleryCategoryTitle,
  getGalleryFeatures,
} from '../lib/playground-gallery';
import { buildPlaygroundNavModel } from '../lib/playground-nav';
import type { ProjectSummary } from '../lib/project-types';
import type { Example } from '../lib/types';
import type { VersionInfo } from '../lib/versions';
import { CapturePreview } from './CapturePreview';
import styles from './PlaygroundGallery.module.scss';
import { css, cx } from './react-utils';
import { useCaptureIntent } from './useCaptureIntent';
import { useCaptureMedia } from './useCaptureMedia';

export type { GalleryRecentExample } from '../lib/playground-gallery';

export interface GalleryProps {
  examples: readonly Example[];
  selectedVersion: VersionInfo | null;
  loaded: boolean;
  loadError: string | null;
  locale?: 'en' | 'de';
  baseUrl: string;
  projects?: readonly ProjectSummary[];
  recentExamples?: readonly GalleryRecentExample[];
  onSelectExample(path: string): void;
  onRetryCatalog(): void;
  onNewProject(template?: string): void;
  onImportProject(): void;
  onOpenProject(id: string): void;
  onDeleteProject?(id: string): void;
  onDuplicateProject?(id: string): void;
}

const EMPTY_PROJECTS: readonly ProjectSummary[] = [];
const EMPTY_RECENTS: readonly GalleryRecentExample[] = [];
const PAGE_SIZE = 12;

const plainClick = (event: MouseEvent<HTMLAnchorElement>): boolean =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

const OpenArrow = (): JSX.Element => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true" focusable="false">
    <path d="M4 12 12 4M4 4h8v8" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

const featureLabel = (value: string): string => {
  const labels: Record<string, string> = {
    webgpu: 'WebGPU',
    webgl2: 'WebGL2',
    ui: 'UI',
    fx: 'Effects',
    offscreenCanvas: 'Offscreen canvas',
    webWorkers: 'Web workers',
  };

  return labels[value] ?? value.replaceAll('-', ' ').replace(/^\w/, character => character.toUpperCase());
};

export const PlaygroundGallery = ({
  examples,
  selectedVersion,
  loaded,
  loadError,
  locale = 'en',
  baseUrl,
  projects = EMPTY_PROJECTS,
  recentExamples = EMPTY_RECENTS,
  onSelectExample,
  onRetryCatalog,
  onNewProject,
  onImportProject,
  onOpenProject,
  onDeleteProject,
  onDuplicateProject,
}: GalleryProps): JSX.Element => {
  const id = useId();
  const newProjectRef = useRef<HTMLButtonElement | null>(null);
  const templateDialogRef = useRef<HTMLDialogElement | null>(null);
  const [template, setTemplate] = useState('blank');
  const [category, setCategory] = useState('');
  const [feature, setFeature] = useState('');
  const [selectedCollection, setSelectedCollection] = useState<GalleryCollection | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [showAllProjects, setShowAllProjects] = useState(false);
  const { preview, bindPreview, dismissPreview } = useCaptureIntent();
  const getMedia = useCaptureMedia(baseUrl);
  const versionId = selectedVersion?.id ?? 'current';
  const nativeTsxUnavailable = /^0\.(?:[0-9]|1[0-9]|20)\./.test(versionId);
  const collection = selectedCollection ?? (examples.some(example => example.featured === true) ? 'featured' : 'all');
  const categories = useMemo(() => buildPlaygroundNavModel(examples), [examples]);
  const features = useMemo(() => getGalleryFeatures(examples), [examples]);
  const discoveryExamples = useMemo(() => {
    if (collection !== 'featured') {
      return examples;
    }

    const highlights = getPlaygroundHighlights(examples);
    const highlighted = new Set(highlights.map(example => example.path));

    return [...highlights, ...examples.filter(example => !highlighted.has(example.path))];
  }, [examples, collection]);
  const recentPaths = useMemo(
    () =>
      recentExamples
        .filter(entry => entry.version === versionId)
        .slice()
        .sort((left, right) => right.lastOpenedAt - left.lastOpenedAt)
        .map(entry => entry.path),
    [recentExamples, versionId],
  );
  const filtered = useMemo(
    () => filterGalleryExamples(discoveryExamples, { category, feature, collection }, recentPaths),
    [discoveryExamples, category, feature, collection, recentPaths],
  );
  const orderedProjects = useMemo(() => projects.slice().sort((left, right) => right.updatedAt - left.updatedAt), [projects]);
  const visibleProjects = showAllProjects ? orderedProjects : orderedProjects.slice(0, 3);
  const visibleExamples = filtered.slice(0, limit);
  const hasFilters = Boolean(category || feature);

  const resetFilters = (): void => {
    setCategory('');
    setFeature('');
    setLimit(PAGE_SIZE);
    dismissPreview();
  };

  return (
    <section className={css(styles, 'root')} aria-labelledby={`${id}-title`} data-playground-gallery>
      <header className={css(styles, 'header')}>
        <div>
          <p className={css(styles, 'eyebrow')}>ExoJS / Create</p>
          <h1 id={`${id}-title`}>Playground</h1>
          <p className={css(styles, 'intro')}>Explore a working example. Make it your own.</p>
        </div>
        <div className={css(styles, 'header-actions')}>
          <button type="button" className={css(styles, 'secondary-button')} onClick={onImportProject}>
            Import project
          </button>
          <button
            ref={newProjectRef}
            type="button"
            className={css(styles, 'secondary-button')}
            aria-haspopup="dialog"
            onClick={() => {
              setTemplate('blank');
              templateDialogRef.current?.showModal();
            }}
          >
            <span aria-hidden="true">+</span> New project
          </button>
        </div>
      </header>

      {projects.length > 0 && (
        <section className={css(styles, 'projects')} aria-labelledby={`${id}-projects`}>
          <div className={css(styles, 'section-heading')}>
            <div>
              <h2 id={`${id}-projects`}>Pick up where you left off</h2>
              <p>Your projects, saved in this browser.</p>
            </div>
            {projects.length > 3 && (
              <button type="button" className={css(styles, 'text-button')} onClick={() => setShowAllProjects(value => !value)}>
                {showAllProjects ? 'Show recent' : `View all ${projects.length}`}
              </button>
            )}
          </div>
          <ul className={css(styles, 'project-list')}>
            {visibleProjects.map(project => (
              <li key={project.id} className={css(styles, 'project')}>
                <a
                  href={`${baseUrl}${locale}/playground/?project=${encodeURIComponent(project.id)}`}
                  onClick={event => {
                    if (plainClick(event)) {
                      event.preventDefault();
                      onOpenProject(project.id);
                    }
                  }}
                >
                  <span className={css(styles, 'project-icon')} aria-hidden="true">
                    <OpenArrow />
                  </span>
                  <span className={css(styles, 'project-name')}>{project.name}</span>
                  <span className={css(styles, 'project-meta')}>
                    {project.engine.versionId === 'current' ? 'Current' : `v${project.engine.versionId}`} · Edited{' '}
                    <time dateTime={new Date(project.updatedAt).toISOString()}>
                      {new Date(project.updatedAt).toLocaleDateString(locale, { month: 'short', day: 'numeric' })}
                    </time>
                  </span>
                </a>
                {(onDuplicateProject !== undefined || onDeleteProject !== undefined) && (
                  <div className={css(styles, 'project-actions')}>
                    {onDuplicateProject && (
                      <button type="button" aria-label={`Duplicate ${project.name}`} onClick={() => onDuplicateProject(project.id)}>
                        Duplicate
                      </button>
                    )}
                    {onDeleteProject && (
                      <button type="button" aria-label={`Delete ${project.name}`} onClick={() => onDeleteProject(project.id)}>
                        Delete
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby={`${id}-examples`}>
        <div className={css(styles, 'section-heading')}>
          <h2 id={`${id}-examples`}>Explore examples</h2>
        </div>

        <div className={css(styles, 'filters')} role="group" aria-label="Filter examples">
          <label htmlFor={`${id}-category`}>
            <span className={css(styles, 'field-label')}>Category</span>
            <select
              id={`${id}-category`}
              value={category}
              onChange={event => {
                setCategory(event.currentTarget.value);
                setSelectedCollection('all');
                setLimit(PAGE_SIZE);
              }}
            >
              <option value="">All categories</option>
              {categories.map(item => (
                <option key={item.slug} value={item.slug}>
                  {item.title} ({item.examples.length})
                </option>
              ))}
            </select>
          </label>
          <label htmlFor={`${id}-feature`}>
            <span className={css(styles, 'field-label')}>Feature</span>
            <select
              id={`${id}-feature`}
              value={feature}
              onChange={event => {
                setFeature(event.currentTarget.value);
                setSelectedCollection('all');
                setLimit(PAGE_SIZE);
              }}
            >
              <option value="">All features</option>
              {features.map(item => (
                <option key={item} value={item}>
                  {featureLabel(item)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className={css(styles, 'collection-bar')}>
          <div className={css(styles, 'collections')} role="group" aria-label="Example collection">
            {(['featured', 'all', 'recent'] as const).map(value => (
              <button
                key={value}
                type="button"
                aria-pressed={collection === value}
                onClick={() => {
                  setSelectedCollection(value);
                  setLimit(PAGE_SIZE);
                  dismissPreview();
                }}
              >
                {{ featured: 'Featured', all: 'All examples', recent: 'Recently opened' }[value]}
              </button>
            ))}
          </div>
        </div>

        <div className={css(styles, 'result-summary')}>
          <p role="status" aria-live="polite">
            {loaded ? `${filtered.length} ${filtered.length === 1 ? 'example' : 'examples'}` : 'Loading examples…'}
            {collection === 'recent' && loaded ? ' opened in this version' : ''}
          </p>
          {hasFilters && (
            <button type="button" className={css(styles, 'text-button')} onClick={resetFilters}>
              Clear filters
            </button>
          )}
        </div>

        {loadError && (
          <div className={css(styles, 'empty')} role="alert">
            <h3>Examples could not be loaded</h3>
            <p>{loadError}</p>
            <button type="button" className={css(styles, 'secondary-button')} onClick={onRetryCatalog}>
              Try again
            </button>
          </div>
        )}
        {!loadError && loaded && filtered.length === 0 && (
          <div className={css(styles, 'empty')}>
            <h3>{collection === 'recent' ? 'Your next example is waiting' : 'No matching examples'}</h3>
            <p>{collection === 'recent' ? 'Examples you open in this version will appear here.' : 'Try another category or feature.'}</p>
            <button
              type="button"
              className={css(styles, 'secondary-button')}
              onClick={() => {
                resetFilters();
                setSelectedCollection('all');
              }}
            >
              Browse all examples
            </button>
          </div>
        )}

        {!loadError && (
          <div className={css(styles, 'grid')}>
            {visibleExamples.map(example => {
              const media = getMedia(example.path, versionId);
              const isTool = versionId === 'current' && example.path === 'debug-layer/asset-browser.js';

              return (
                <a
                  key={`${versionId}:${example.path}`}
                  href={buildGalleryExampleHref(example.path, versionId, locale, baseUrl)}
                  className={css(styles, 'card')}
                  data-gallery-example={example.path}
                  {...bindPreview(example.path)}
                  onClick={event => {
                    if (!isTool && plainClick(event)) {
                      event.preventDefault();
                      dismissPreview();
                      onSelectExample(example.path);
                    }
                  }}
                >
                  <div className={css(styles, 'capture')}>
                    <CapturePreview title={example.title} media={media} baseUrl={baseUrl} active={preview?.path === example.path} />
                  </div>
                  <div className={css(styles, 'card-body')}>
                    <p className={css(styles, 'category')}>{getGalleryCategoryTitle(example.section)}</p>
                    <h3>
                      {example.title}
                      <span aria-hidden="true">
                        <OpenArrow />
                      </span>
                    </h3>
                    <p className={css(styles, 'description')}>{example.description}</p>
                    <div className={css(styles, 'facts')}>
                      {example.level && <span>{example.level === 'intro' ? 'Beginner' : featureLabel(example.level)}</span>}
                      {example.capabilities?.slice(0, 2).map(capability => (
                        <span key={capability}>{featureLabel(capability)}</span>
                      ))}
                      {isTool && <span>Developer tool</span>}
                    </div>
                  </div>
                </a>
              );
            })}
          </div>
        )}

        {!loadError && filtered.length > limit && (
          <div className={css(styles, 'more')}>
            <button
              type="button"
              className={cx(css(styles, 'secondary-button'), css(styles, 'more-button'))}
              onClick={() => setLimit(value => value + PAGE_SIZE)}
            >
              Show more examples <span>{filtered.length - limit} remaining</span>
            </button>
          </div>
        )}
      </section>
      <dialog
        ref={templateDialogRef}
        className={css(styles, 'template-dialog')}
        aria-labelledby={`${id}-template-title`}
        onClose={() => newProjectRef.current?.focus()}
      >
        <form
          method="dialog"
          onSubmit={event => {
            event.preventDefault();

            if (template === 'tsx' && nativeTsxUnavailable) {
              return;
            }

            templateDialogRef.current?.close();
            onNewProject(template);
          }}
        >
          <h2 id={`${id}-template-title`}>New project</h2>
          <p>Choose a starting point. Your work stays in this browser.</p>
          <fieldset>
            <legend>Starting point</legend>
            {[
              { id: 'blank', title: 'Blank project', description: 'Start with a minimal TypeScript scene.' },
              { id: 'shapes', title: 'Rotating shapes', description: 'A small TypeScript scene to edit and explore.' },
              { id: 'tsx', title: 'Native ExoJS TSX', description: 'ExoJS nodes, widget callbacks, and refs.' },
            ].map(option => (
              <label key={option.id} data-disabled={option.id === 'tsx' && nativeTsxUnavailable ? 'true' : undefined}>
                <input
                  type="radio"
                  name={`${id}-template`}
                  value={option.id}
                  checked={template === option.id}
                  disabled={option.id === 'tsx' && nativeTsxUnavailable}
                  onChange={() => setTemplate(option.id)}
                />
                <span>
                  <strong>{option.title}</strong>
                  <span>{option.description}</span>
                  {option.id === 'tsx' && nativeTsxUnavailable && <span>Available in Current / Next.</span>}
                </span>
              </label>
            ))}
          </fieldset>
          <div className={css(styles, 'dialog-actions')}>
            <button type="button" className={css(styles, 'secondary-button')} onClick={() => templateDialogRef.current?.close()}>
              Cancel
            </button>
            <button type="submit" className={css(styles, 'primary-button')} disabled={template === 'tsx' && nativeTsxUnavailable}>
              Create project
            </button>
          </div>
        </form>
      </dialog>
    </section>
  );
};
